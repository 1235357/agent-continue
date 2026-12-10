@echo off
setlocal
echo ================================================================
echo  Agent Continue Windows Bridge - One-Click Installer
echo ================================================================
echo.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0bridge\Install-WindowsBridge.ps1" %*
if errorlevel 1 (
  echo.
  echo Installation encountered an issue. Review the message above.
  pause
  exit /b 1
)
echo.
set "BRIDGE_PORT=39140"
for /f "usebackq delims=" %%P in (`powershell.exe -NoProfile -Command "try { $f = Join-Path $env:LOCALAPPDATA 'AgentContinueBridge\bridge-port.json'; if (Test-Path -LiteralPath $f) { $p = (Get-Content -LiteralPath $f -Raw | ConvertFrom-Json).port; if ($p -ge 1024 -and $p -le 65535) { Write-Output ([int]$p) } } } catch {}" 2^>nul`) do set "BRIDGE_PORT=%%P"
echo Setup complete! Your local Control Center is ready at http://127.0.0.1:%BRIDGE_PORT%/ui
timeout /t 5 >nul
endlocal
