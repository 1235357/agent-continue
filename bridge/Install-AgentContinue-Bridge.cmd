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
echo Setup complete! Your local Control Center is ready at http://127.0.0.1:39140/ui
timeout /t 5 >nul
endlocal
