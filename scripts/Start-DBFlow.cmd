@echo off
rem ============================================================
rem  DBFlow portable entry (double-click after unzip).
rem  Launches the bundled Node runtime + daemon in the background,
rem  then exits. The panel appears inside the Doubao window.
rem ============================================================
setlocal
chcp 65001 >nul 2>&1
echo DBFlow launcher starting...
if not exist "%~dp0DBFlowLauncher.exe" (
  echo ERROR: %~dp0DBFlowLauncher.exe was not found.
  pause
  exit /b 1
)
"%~dp0DBFlowLauncher.exe"
exit /b %ERRORLEVEL%
