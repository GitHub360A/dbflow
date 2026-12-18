@echo off
rem ============================================================
rem  DoubaoDaddy portable entry (double-click after unzip).
rem  Launches the bundled Node runtime + daemon in the background,
rem  then exits. The panel appears inside the Doubao window.
rem ============================================================
setlocal
chcp 65001 >nul 2>&1
echo DoubaoDaddy launcher starting...
if not exist "%~dp0DoubaoDaddyLauncher.exe" (
  echo ERROR: %~dp0DoubaoDaddyLauncher.exe was not found.
  pause
  exit /b 1
)
"%~dp0DoubaoDaddyLauncher.exe"
exit /b %ERRORLEVEL%
