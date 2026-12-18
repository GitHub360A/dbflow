@echo off
rem Stop only this extracted package's DoubaoDaddy daemon.
rem Doubao keeps running and account data is not deleted.
setlocal
if not exist "%~dp0DoubaoDaddyLauncher.exe" (
  echo ERROR: DoubaoDaddyLauncher.exe was not found beside this script.
  pause
  exit /b 1
)
"%~dp0DoubaoDaddyLauncher.exe" --stop-lifecycle --app-dir "%~dp0"
if errorlevel 1 (
  echo ERROR: Could not stop this package's DoubaoDaddy daemon. Retry or reboot.
  pause
  exit /b 1
)
echo DoubaoDaddy stopped. Account data was not deleted.
