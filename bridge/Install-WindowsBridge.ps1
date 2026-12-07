param(
  [ValidateSet('openai', 'auto', 'tailscale', 'cloudflare', 'local')]
  [string]$Mode = 'openai',
  [int]$Port = 39140,
  [string]$PublicUrl = '',
  [string]$CloudflareToken = '',
  [string]$OpenAIProfile = 'private-research',
  [string]$TunnelId = '',
  [string]$ApiKey = '',
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'AgentContinueBridge'),
  [switch]$WorkspaceOnly,
  [string[]]$Workspace = @(),
  [switch]$NoTray,
  [switch]$NoStart,
  [switch]$NoOpenBrowser,
  [switch]$SkipOneClick,
  [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
$taskName = 'AgentContinue Bridge Daemon'
$startupDir = [Environment]::GetFolderPath('Startup')
$trayShortcut = Join-Path $startupDir 'AgentContinue Bridge Tray.lnk'
$daemonShortcut = Join-Path $startupDir 'AgentContinue Bridge Daemon.lnk'
$legacyOfficialShortcut = Join-Path $startupDir 'AgentContinue Official Runtime.lnk'

if ($Uninstall) {
  Write-Host 'Uninstalling Agent Continue Windows Bridge persistence...'
  Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $trayShortcut -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $daemonShortcut -Force -ErrorAction SilentlyContinue
  Write-Host "Removed startup persistence. User data in $InstallDir was preserved."
  exit 0
}

$scriptRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = Split-Path -Parent $scriptRoot

# 1. Environment auto-check (Node.js >= 20; attempt silent winget install if missing)
$nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $nodeCmd -and (Test-Path -LiteralPath "$env:ProgramFiles\nodejs\node.exe")) {
  $nodeCmd = Get-Command "$env:ProgramFiles\nodejs\node.exe" -ErrorAction SilentlyContinue
}
if (-not $nodeCmd) {
  $wingetCmd = Get-Command winget.exe -ErrorAction SilentlyContinue
  if ($wingetCmd) {
    Write-Host 'Node.js not detected; installing OpenJS.NodeJS.LTS via winget...'
    & $wingetCmd.Source install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements --silent | Out-Null
    $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
    $nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
    if (-not $nodeCmd -and (Test-Path -LiteralPath "$env:ProgramFiles\nodejs\node.exe")) {
      $nodeCmd = Get-Command "$env:ProgramFiles\nodejs\node.exe" -ErrorAction SilentlyContinue
    }
  }
}
if (-not $nodeCmd) {
  throw 'Node.js (>= 20) is required. Install Node.js LTS via: winget install OpenJS.NodeJS.LTS'
}
$nodeExe = $nodeCmd.Source
$wscriptExe = Join-Path $env:SystemRoot 'System32\wscript.exe'

$appDir = Join-Path $InstallDir 'app'
$bridgeDst = Join-Path $appDir 'bridge'
$mcpDst = Join-Path $appDir 'native\desktop-commander'
New-Item -ItemType Directory -Path $bridgeDst -Force | Out-Null
New-Item -ItemType Directory -Path $mcpDst -Force | Out-Null

$bridgeFiles = @(
  'mcp-security.mjs',
  'oauth-server.mjs',
  'one-click-engine.mjs',
  'streamable-http-server.mjs',
  'tunnel-supervisor.mjs',
  'windows-bridge-cli.mjs',
  'AgentContinueBridgeTray.ps1',
  'Install-WindowsBridge.ps1',
  'Run-HiddenBridge.vbs'
)
foreach ($file in $bridgeFiles) {
  $srcPath = Join-Path $scriptRoot $file
  if (Test-Path -LiteralPath $srcPath) {
    Copy-Item -LiteralPath $srcPath -Destination (Join-Path $bridgeDst $file) -Force
  }
}
$mcpSrc = Join-Path $repoRoot 'native\desktop-commander\windows-full-mcp.mjs'
if (-not (Test-Path -LiteralPath $mcpSrc)) {
  $mcpSrc = Join-Path $appDir 'native\desktop-commander\windows-full-mcp.mjs'
}
Copy-Item -LiteralPath $mcpSrc -Destination (Join-Path $mcpDst 'windows-full-mcp.mjs') -Force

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

# 2. Register OS-level persistent Windows Scheduled Task (AtLogOn + optional AtStartup when elevated + infinite RestartOnFailure)
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$taskRegistered = $false
try {
  $action = New-ScheduledTaskAction -Execute $wscriptExe -Argument $daemonArgs -WorkingDirectory $InstallDir
  $triggers = @((New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME))
  if ($isAdmin) {
    $triggers += (New-ScheduledTaskTrigger -AtStartup)
  }
  $settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -RestartCount 999 `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -MultipleInstances IgnoreNew
  Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $triggers -Settings $settings -Force | Out-Null
  $taskRegistered = $true
  $scopeLabel = if ($isAdmin) { 'AtStartup + AtLogOn + RestartOnFailure' } else { 'AtLogOn + RestartOnFailure' }
  Write-Host "Registered OS-level Windows Scheduled Task '$taskName' ($scopeLabel, mode: $effectiveMode)."
} catch {
  $wsh = New-Object -ComObject WScript.Shell
  $sc = $wsh.CreateShortcut($daemonShortcut)
  $sc.TargetPath = $wscriptExe
  $sc.Arguments = $daemonArgs
  $sc.WorkingDirectory = $InstallDir
  $sc.WindowStyle = 7
  $sc.Save()
  Write-Host "Registered Startup Folder persistence: $daemonShortcut"
}

# Avoid split-brain duplicate tunnel-client launches on reboot when Bridge Daemon supervises OpenAI Official Tunnel
if ($taskRegistered -and $effectiveMode -eq 'openai' -and (Test-Path -LiteralPath $legacyOfficialShortcut)) {
  Remove-Item -LiteralPath $legacyOfficialShortcut -Force -ErrorAction SilentlyContinue
  Write-Host 'Consolidated legacy one-shot Startup shortcut into unified OS-level Bridge Watchdog.'
}

if (-not $NoTray) {
  $trayScript = Join-Path $bridgeDst 'AgentContinueBridgeTray.ps1'
  $trayEngine = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $trayArgs = '//B //NoLogo "{0}" "{1}" -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "{2}" -Port {3} -DataDir "{4}"' -f $hiddenLauncher,$trayEngine,$trayScript,$Port,$InstallDir
  $wsh = New-Object -ComObject WScript.Shell
  $sc = $wsh.CreateShortcut($trayShortcut)
  $sc.TargetPath = $wscriptExe
  $sc.Arguments = $trayArgs
  $sc.WorkingDirectory = $InstallDir
  $sc.WindowStyle = 7
  $sc.Save()
  Write-Host "Registered System Tray auto-start: $trayShortcut"
}

if (-not $NoStart) {
  # Restart cleanly if an older daemon instance is currently bound to $Port (handles VBS-quoted args!)
  try {
    Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    Get-CimInstance Win32_Process -Filter "Name='node.exe' OR Name='wscript.exe'" -ErrorAction SilentlyContinue |
      Where-Object { $_.CommandLine -match 'windows-bridge-cli\.mjs' -and $_.CommandLine -match "--port""?\s+""?$Port\b" } |
      ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    for ($w = 0; $w -lt 10; $w++) {
      $busy = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
      if (-not $busy) { break }
      Start-Sleep -Milliseconds 300
    }
  } catch { }

  if ($taskRegistered) {
    Start-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  } else {
    Start-Process -FilePath $wscriptExe -ArgumentList $daemonArgs -WorkingDirectory $InstallDir -WindowStyle Hidden
  }

  $ready = $null
  for ($i = 0; $i -lt 20; $i++) {
    Start-Sleep -Milliseconds 500
    try {
      $ready = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/readyz" -TimeoutSec 3
      if ($ready.ok) { break }
    } catch { }
  }

  # 3. Auto-run unified One-Click Setup, Official tunnel-client v0.0.22 Upgrade, 18-Tool MCP & Doctor!
  if (-not $SkipOneClick) {
    $ocArgs = @($cliEntry, 'one-click', '--port', "$Port", '--data-dir', $InstallDir, '--profile', $OpenAIProfile, '--skip-persistence')
    if ($TunnelId) { $ocArgs += @('--tunnel-id', $TunnelId) }
    if ($ApiKey) { $ocArgs += @('--api-key', $ApiKey) }
    Write-Host 'Running integrated One-Click Setup, Official tunnel-client check, 18-tool MCP & Doctor...'
    & $nodeExe @ocArgs
  }

  Write-Host ''
  Write-Host '=== Agent Continue Windows Bridge Installed & Running ==='
  Write-Host "Local Control Panel: http://127.0.0.1:$Port/ui"
  if ($ready) {
    Write-Host "Tunnel Mode:         $($ready.tunnelMode)"
    Write-Host "MCP Endpoint URL:    $($ready.mcpUrl)"
  }
  Write-Host "Operator PIN file:   $(Join-Path $InstallDir 'operator-pin.txt')"
  if (-not $NoTray) {
    $existingTray = Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue |
      Where-Object { $_.CommandLine -match 'AgentContinueBridgeTray\.ps1' }
    if (-not $existingTray) {
      Start-Process -FilePath $wscriptExe -ArgumentList $trayArgs -WorkingDirectory $InstallDir -WindowStyle Hidden
    }
  }
  if (-not $NoOpenBrowser -and [Environment]::UserInteractive -and $ready) {
    try { Start-Process "http://127.0.0.1:$Port/ui" } catch { }
  }
}
