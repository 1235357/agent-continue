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
$legacyOfficialShortcut = Join-Path $startupDir 'AgentContinue Official Runtime.lnk'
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

if ($Uninstall) {
  Write-Host 'Uninstalling Agent Continue Windows Bridge persistence...'
  Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
  try {
    $escapedDir = [Regex]::Escape($InstallDir)
    Get-CimInstance Win32_Process -Filter "Name='node.exe' OR Name='powershell.exe' OR Name='wscript.exe'" -ErrorAction SilentlyContinue |
      Where-Object {
        ($_.CommandLine -match 'windows-bridge-cli\.mjs' -or $_.CommandLine -match 'AgentContinueBridgeTray\.ps1') -and
        ($_.CommandLine -match ($escapedDir + '(?=\\|"|\s|$)'))
      } |
      ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  } catch { }
  Remove-Item -LiteralPath $trayShortcut -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $daemonShortcut -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $legacyOfficialShortcut -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath (Join-Path $InstallDir 'bridge-port.json') -Force -ErrorAction SilentlyContinue
  Write-Host "Removed startup persistence. User data in $InstallDir was preserved."
  exit 0
}

$scriptRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = Split-Path -Parent $scriptRoot

# 1. Environment auto-check (Node.js >= 22; prefer zero-UAC portable Node LTS ZIP, fallback to winget)
function Test-NodeBinaryVersion {
  param([string]$ExePath)
  if (-not $ExePath -or -not (Test-Path -LiteralPath $ExePath)) { return $false }
  try {
    $verStr = (& $ExePath -p "process.versions.node.split('.')[0]" 2>$null | Select-Object -First 1)
    return ([int]$verStr -ge 22)
  } catch { return $false }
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
    $actualHash = (Get-FileHash -LiteralPath $zipFile -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actualHash -cne $expectedHash) {
      throw "SHA-256 verification failed for $zipName"
    }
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
    Write-BridgeInstallLog ("Portable Node.js LTS install failed: " + $_.Exception.Message) 'WARN'
    Write-Warning ("Portable Node.js LTS install failed ({0}); falling back to winget..." -f $_.Exception.Message)
  } finally {
    Remove-Item -LiteralPath $portableStage -Recurse -Force -ErrorAction SilentlyContinue
  }
}

if (-not $nodeExe) {
  $wingetCmd = Get-Command winget.exe -ErrorAction SilentlyContinue
  if ($wingetCmd) {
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
Write-BridgeInstallLog "Resolved Node.js executable: $nodeExe"
$wscriptExe = Join-Path $env:SystemRoot 'System32\wscript.exe'

$appDir = Join-Path $InstallDir 'app'
$bridgeDst = Join-Path $appDir 'bridge'
$mcpDst = Join-Path $appDir 'native\desktop-commander'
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

$effectiveMode = if ($Mode -eq 'auto') { 'openai' } else { $Mode }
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
$daemonArgs = '//B //NoLogo "{0}" "{1}" {2}' -f $hiddenLauncher,$nodeExe,$argLine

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
  $wsh = New-Object -ComObject WScript.Shell
  $sc = $wsh.CreateShortcut($daemonShortcut)
  $sc.TargetPath = $wscriptExe
  $sc.Arguments = $daemonArgs
  $sc.WorkingDirectory = $InstallDir
  $sc.WindowStyle = 7
  $sc.Save()
  Write-Host "Registered Startup Folder persistence: $daemonShortcut"
}

function Register-BridgeTrayShortcut {
  param([int]$LivePort)
  if ($NoTray) { return $null }
  $trayScript = Join-Path $bridgeDst 'AgentContinueBridgeTray.ps1'
  $trayEngine = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $trayArgs = '//B //NoLogo "{0}" "{1}" -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "{2}" -Port {3} -DataDir "{4}"' -f $hiddenLauncher,$trayEngine,$trayScript,$LivePort,$InstallDir
  if (-not $NoPersist) {
    $wsh = New-Object -ComObject WScript.Shell
    $sc = $wsh.CreateShortcut($trayShortcut)
    $sc.TargetPath = $wscriptExe
    $sc.Arguments = $trayArgs
    $sc.WorkingDirectory = $InstallDir
    $sc.WindowStyle = 7
    $sc.Save()
    Write-Host "Registered System Tray auto-start: $trayShortcut"
  }
  return $trayArgs
}

function Get-BridgeReadyOnRange {
  param([string]$DataDir, [int]$From, [int]$To, [int]$Rounds)
  $portFile = Join-Path $DataDir 'bridge-port.json'
  $tokFile = Join-Path $DataDir 'local-control-token.txt'
  for ($r = 0; $r -lt $Rounds; $r++) {
    $candidates = @($From..$To)
    if (Test-Path -LiteralPath $portFile) {
      try {
        $pf = Get-Content -LiteralPath $portFile -Raw -ErrorAction SilentlyContinue | ConvertFrom-Json -ErrorAction SilentlyContinue
        if ($pf -and $pf.port -ge $From -and $pf.port -le $To) {
          $candidates = @([int]$pf.port) + @($candidates | Where-Object { $_ -ne [int]$pf.port })
        }
      } catch { }
    }
    $localToken = ''
    if (Test-Path -LiteralPath $tokFile) {
      try { $localToken = (Get-Content -LiteralPath $tokFile -Raw -ErrorAction SilentlyContinue).Trim() } catch { $localToken = '' }
    }
    foreach ($p in $candidates) {
      try {
        $probe = Invoke-RestMethod -Uri "http://127.0.0.1:$p/readyz" -TimeoutSec 2
        if ($probe -and $probe.ok -and $probe.bridge -eq $true -and [int]$probe.port -eq $p) {
          if ($localToken) {
            $authProbe = Invoke-RestMethod -Uri "http://127.0.0.1:$p/api/status" -Headers @{ 'X-Bridge-Local-Token' = $localToken } -TimeoutSec 2
            if ($authProbe -and $authProbe.ok) { return @{ port = $p; data = $probe } }
          } else {
            return @{ port = $p; data = $probe }
          }
        }
      } catch { }
    }
    Start-Sleep -Milliseconds 400
  }
  return $null
}

# 2. Register OS-level persistent Windows Scheduled Task (AtLogOn Interactive in non-admin sessions when allowed; silent Startup .lnk fallback)
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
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

  if (-not $isAdmin) {
    try {
      $currentUserId = [Security.Principal.WindowsIdentity]::GetCurrent().Name
      if (-not $currentUserId) { $currentUserId = $env:USERNAME }
      $psRunner = (Get-Command pwsh.exe -ErrorAction SilentlyContinue | Select-Object -First 1).Source
      if (-not $psRunner) { $psRunner = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe' }
      $escNode = $nodeExe.Replace("'", "''")
      $escArgs = $argLine.Replace("'", "''")
      $escDir = $InstallDir.Replace("'", "''")
      $hiddenPsCmd = "-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -Command `"& { `$p = Start-Process -FilePath '$escNode' -ArgumentList '$escArgs' -WorkingDirectory '$escDir' -WindowStyle Hidden -PassThru; if (`$p) { `$p.WaitForExit(); exit `$p.ExitCode } }`""
      $action = New-ScheduledTaskAction -Execute $psRunner -Argument $hiddenPsCmd -WorkingDirectory $InstallDir
      $triggers = @((New-ScheduledTaskTrigger -AtLogOn -User $currentUserId))
      $principal = New-ScheduledTaskPrincipal -UserId $currentUserId -LogonType Interactive -RunLevel Limited
      Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $triggers -Settings $settings -Principal $principal -Force -ErrorAction Stop | Out-Null
      $taskRegistered = $true
      Remove-Item -LiteralPath $daemonShortcut -Force -ErrorAction SilentlyContinue
      $scopeLabel = 'AtLogOn (Interactive) + RestartOnFailure'
      Write-Host "Registered user-scoped Windows Scheduled Task '$taskName' ($scopeLabel, mode: $effectiveMode)."
      Write-BridgeInstallLog "Registered user-scoped Scheduled Task '$taskName' ($scopeLabel, mode=$effectiveMode)"
    } catch {
      Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
      New-BridgeStartupShortcut
      Write-BridgeInstallLog "Non-elevated Scheduled Task denied ($($_.Exception.Message)); registered HKCU Startup shortcut silently."
    }
  } else {
    try {
      $action = New-ScheduledTaskAction -Execute $wscriptExe -Argument $daemonArgs -WorkingDirectory $InstallDir
      $triggers = @((New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME), (New-ScheduledTaskTrigger -AtStartup))
      Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $triggers -Settings $settings -Force -ErrorAction Stop | Out-Null
      $taskRegistered = $true
      Remove-Item -LiteralPath $daemonShortcut -Force -ErrorAction SilentlyContinue
      $scopeLabel = 'AtStartup + AtLogOn + RestartOnFailure'
      Write-Host "Registered OS-level Windows Scheduled Task '$taskName' ($scopeLabel, mode: $effectiveMode)."
      Write-BridgeInstallLog "Registered Scheduled Task '$taskName' ($scopeLabel, mode=$effectiveMode)"
    } catch {
      New-BridgeStartupShortcut
      Write-BridgeInstallLog "Scheduled Task denied ($($_.Exception.Message)); registered Startup shortcut instead."
    }
  }

  # Avoid split-brain duplicate tunnel-client launches on reboot when Bridge Daemon supervises OpenAI Official Tunnel
  if ($effectiveMode -eq 'openai' -and (Test-Path -LiteralPath $legacyOfficialShortcut)) {
    Remove-Item -LiteralPath $legacyOfficialShortcut -Force -ErrorAction SilentlyContinue
    Write-Host 'Consolidated legacy one-shot Startup shortcut into unified Bridge Watchdog.'
  }

  [void](Register-BridgeTrayShortcut -LivePort $Port)
} else {
  Write-BridgeInstallLog 'Skipped OS persistence registration (-NoPersist).'
}

if (-not $NoStart) {
  # Restart cleanly if an older daemon instance for this dataDir is currently running
  try {
    $priorLivePort = $Port
    $portJsonPath = Join-Path $InstallDir 'bridge-port.json'
    if (Test-Path -LiteralPath $portJsonPath) {
      try {
        $pfOld = Get-Content -LiteralPath $portJsonPath -Raw -ErrorAction SilentlyContinue | ConvertFrom-Json -ErrorAction SilentlyContinue
        if ($pfOld -and $pfOld.port -ge 1024 -and $pfOld.port -le 65535) { $priorLivePort = [int]$pfOld.port }
      } catch { }
    }
    Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    $escapedDir = [Regex]::Escape($InstallDir)
    $defaultInstallDir = Join-Path $env:LOCALAPPDATA 'AgentContinueBridge'
    $isDefaultInstall = [IO.Path]::GetFullPath($InstallDir).Equals([IO.Path]::GetFullPath($defaultInstallDir), [StringComparison]::OrdinalIgnoreCase)
    Get-CimInstance Win32_Process -Filter "Name='node.exe' OR Name='wscript.exe'" -ErrorAction SilentlyContinue |
      Where-Object {
        $_.CommandLine -match 'windows-bridge-cli\.mjs' -and (
          ($_.CommandLine -match ($escapedDir + '(?=\\|"|\s|$)')) -or
          ($isDefaultInstall -and -not ($_.CommandLine -match '--data-dir'))
        )
      } |
      ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    $waitPorts = @($Port, $priorLivePort) | Select-Object -Unique
    for ($w = 0; $w -lt 12; $w++) {
      $busy = Get-NetTCPConnection -LocalPort $waitPorts -State Listen -ErrorAction SilentlyContinue
      if (-not $busy) { break }
      Start-Sleep -Milliseconds 300
    }
  } catch { }

  if ($taskRegistered) {
    Start-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    Write-BridgeInstallLog "Started Scheduled Task '$taskName'"
  } else {
    Start-Process -FilePath $wscriptExe -ArgumentList $daemonArgs -WorkingDirectory $InstallDir -WindowStyle Hidden
    Write-BridgeInstallLog 'Started Bridge daemon directly via wscript.exe'
  }

  $maxRangeEnd = $Port + 10
  $readyInfo = Get-BridgeReadyOnRange -DataDir $InstallDir -From $Port -To $maxRangeEnd -Rounds 14

  if (-not $readyInfo -and $taskRegistered) {
    Write-BridgeInstallLog 'Scheduled Task did not respond on /readyz within 6s; stopping task and falling back to direct wscript.exe launch.' 'WARN'
    Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 300
    Start-Process -FilePath $wscriptExe -ArgumentList $daemonArgs -WorkingDirectory $InstallDir -WindowStyle Hidden
    $readyInfo = Get-BridgeReadyOnRange -DataDir $InstallDir -From $Port -To $maxRangeEnd -Rounds 16
  }

  $actualPort = if ($readyInfo) { [int]$readyInfo.port } else { $Port }
  $ready = if ($readyInfo) { $readyInfo.data } else { $null }

  if (-not ($ready -and $ready.ok)) {
    $syntaxOut = ''
    try { $syntaxOut = (& $nodeExe --check $cliEntry 2>&1 | Out-String).Trim() } catch { $syntaxOut = $_.Exception.Message }
    Write-BridgeInstallLog "Daemon failed to respond on 127.0.0.1:${Port}..${maxRangeEnd}/readyz within timeout. node --check output: $syntaxOut" 'ERROR'
    $daemonLogPath = Join-Path $InstallDir 'daemon.log'
    $lastDaemonLine = ''
    if (Test-Path -LiteralPath $daemonLogPath) {
      try {
        $tailLines = @(Get-Content -LiteralPath $daemonLogPath -Tail 15 -ErrorAction SilentlyContinue)
        foreach ($dl in $tailLines) {
          $cleanLine = ($dl -replace '(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}', '$1 [REDACTED]' -replace 'sk-[a-zA-Z0-9_-]{8,}', '[REDACTED]').Trim()
          if ($cleanLine) {
            Write-BridgeInstallLog "daemon.log> $cleanLine" 'ERROR'
            $lastDaemonLine = $cleanLine
          }
        }
      } catch { }
    }
    $extraDetail = if ($lastDaemonLine) { " Last daemon log: $lastDaemonLine" } elseif ($syntaxOut) { " Check output: $syntaxOut" } else { '' }
    throw "Windows Bridge daemon failed to listen on http://127.0.0.1:${Port}..${maxRangeEnd}/readyz.$extraDetail Check $installLogPath"
  }
  Write-BridgeInstallLog "Bridge /readyz healthy on port $actualPort (mode=$($ready.tunnelMode))"
  $trayArgs = Register-BridgeTrayShortcut -LivePort $actualPort

  # 3. Auto-run unified One-Click Setup when not browser Step 1
  if (-not $SkipOneClick) {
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
  Write-Host '=== Agent Continue Windows Bridge Installed & Running ==='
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
