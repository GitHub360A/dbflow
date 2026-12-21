@echo off
rem Stop only this extracted package's DBFlow daemon.
rem Doubao keeps running and account data is not deleted.
setlocal
if not exist "%~dp0DBFlowLauncher.exe" (
  echo ERROR: DBFlowLauncher.exe was not found beside this script.
  pause
  exit /b 1
)
"%~dp0DBFlowLauncher.exe" --stop-lifecycle
if errorlevel 1 (
  echo ERROR: Could not stop this package's DBFlow daemon. Retry or reboot.
  pause
  exit /b 1
)
echo DBFlow stopped. Account data was not deleted.
