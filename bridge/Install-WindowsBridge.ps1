param(
  [ValidateSet('auto', 'tailscale', 'cloudflare', 'openai', 'local')]
  [string]$Mode = 'auto',
  [int]$Port = 39140,
  [string]$PublicUrl = '',
  [string]$CloudflareToken = '',
  [string]$OpenAIProfile = 'private-research',
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'AgentContinueBridge'),
  [switch]$WorkspaceOnly,
  [string[]]$Workspace = @(),
  [switch]$NoTray,
  [switch]$NoStart,
  [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
$taskName = 'AgentContinue Bridge Daemon'
$startupDir = [Environment]::GetFolderPath('Startup')
$trayShortcut = Join-Path $startupDir 'AgentContinue Bridge Tray.lnk'
$daemonShortcut = Join-Path $startupDir 'AgentContinue Bridge Daemon.lnk'

if ($Uninstall) {
  Write-Host 'Uninstalling Agent Continue Windows Bridge persistence...'
  Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $trayShortcut -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $daemonShortcut -Force -ErrorAction SilentlyContinue
  Write-Host "Removed startup persistence. User data in $InstallDir was preserved."
  exit 0
}

$scriptRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = Split-Path -Parent $scriptRoot
$nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  throw 'Node.js (>= 20) is required. Install Node.js LTS via: winget install OpenJS.NodeJS.LTS'
}
$nodeExe = $nodeCmd.Source

$appDir = Join-Path $InstallDir 'app'
$bridgeDst = Join-Path $appDir 'bridge'
$mcpDst = Join-Path $appDir 'native\desktop-commander'
New-Item -ItemType Directory -Path $bridgeDst -Force | Out-Null
New-Item -ItemType Directory -Path $mcpDst -Force | Out-Null

foreach ($file in @('mcp-security.mjs', 'oauth-server.mjs', 'streamable-http-server.mjs', 'tunnel-supervisor.mjs', 'windows-bridge-cli.mjs', 'AgentContinueBridgeTray.ps1')) {
  Copy-Item -LiteralPath (Join-Path $scriptRoot $file) -Destination (Join-Path $bridgeDst $file) -Force
}
Copy-Item -LiteralPath (Join-Path $repoRoot 'native\desktop-commander\windows-full-mcp.mjs') -Destination (Join-Path $mcpDst 'windows-full-mcp.mjs') -Force

$cliEntry = Join-Path $bridgeDst 'windows-bridge-cli.mjs'
$cliArgs = @("`"$cliEntry`"", 'start', '--mode', $Mode, '--port', "$Port", '--data-dir', "`"$InstallDir`"")
if ($PublicUrl) { $cliArgs += @('--public-url', "`"$PublicUrl`"") }
if ($CloudflareToken) { $cliArgs += @('--cloudflare-token', "`"$CloudflareToken`"") }
if ($OpenAIProfile) { $cliArgs += @('--openai-profile', "`"$OpenAIProfile`"") }
if ($WorkspaceOnly) { $cliArgs += '--workspace-only' }
foreach ($ws in $Workspace) {
  if ($ws) { $cliArgs += @('--workspace', "`"$ws`"") }
}
$argLine = $cliArgs -join ' '

# Register reboot-safe Windows Scheduled Task (auto-restart on failure, zero browser dependency)
$taskRegistered = $false
try {
  $action = New-ScheduledTaskAction -Execute $nodeExe -Argument $argLine -WorkingDirectory $InstallDir
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
  $settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -RestartCount 999 `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -MultipleInstances IgnoreNew
  Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
  $taskRegistered = $true
  Write-Host "Registered Windows Scheduled Task '$taskName' (AtLogon + RestartOnFailure)."
} catch {
  # Fallback to Startup Folder shortcut when Scheduled Task creation is restricted by local policy
  $wsh = New-Object -ComObject WScript.Shell
  $sc = $wsh.CreateShortcut($daemonShortcut)
  $sc.TargetPath = $nodeExe
  $sc.Arguments = $argLine
  $sc.WorkingDirectory = $InstallDir
  $sc.WindowStyle = 7
  $sc.Save()
  Write-Host "Registered Startup Folder persistence: $daemonShortcut"
}

if (-not $NoTray) {
  $trayScript = Join-Path $bridgeDst 'AgentContinueBridgeTray.ps1'
  $wsh = New-Object -ComObject WScript.Shell
  $sc = $wsh.CreateShortcut($trayShortcut)
  $sc.TargetPath = (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe')
  $sc.Arguments = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$trayScript`" -Port $Port -DataDir `"$InstallDir`""
  $sc.WorkingDirectory = $InstallDir
  $sc.WindowStyle = 7
  $sc.Save()
  Write-Host "Registered System Tray auto-start: $trayShortcut"
}

if (-not $NoStart) {
  if ($taskRegistered) {
    Start-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  } else {
    Start-Process -FilePath $nodeExe -ArgumentList $argLine -WorkingDirectory $InstallDir -WindowStyle Hidden
  }
  Start-Sleep -Seconds 2
  $ready = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/readyz" -TimeoutSec 5
  Write-Host ''
  Write-Host '=== Agent Continue Windows Bridge Installed & Running ==='
  Write-Host "MCP Endpoint URL:    $($ready.mcpUrl)"
  Write-Host "Local Control Panel: http://127.0.0.1:$Port/ui"
  Write-Host "Operator PIN file:   $(Join-Path $InstallDir 'operator-pin.txt')"
  Write-Host "Tunnel Mode:         $($ready.tunnelMode)"
  if (-not $NoTray) {
    $trayScript = Join-Path $bridgeDst 'AgentContinueBridgeTray.ps1'
    Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe') `
      -ArgumentList "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$trayScript`" -Port $Port -DataDir `"$InstallDir`"" `
      -WindowStyle Hidden
  }
}
