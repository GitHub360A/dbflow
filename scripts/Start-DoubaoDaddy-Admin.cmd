@echo off
rem ============================================================
rem  DoubaoDaddy portable entry -- ADMIN MODE (double-click after unzip).
rem  One UAC prompt: after elevation Doubao runs as administrator,
rem  so PowerShell calls it makes inherit the admin token and no
rem  longer trigger a Windows UAC dialog.
rem ============================================================
setlocal
chcp 65001 >nul 2>&1
echo DoubaoDaddy launcher (admin mode) starting...
if not exist "%~dp0DoubaoDaddyLauncher.exe" (
  echo ERROR: %~dp0DoubaoDaddyLauncher.exe was not found.
  pause
  exit /b 1
)
"%~dp0DoubaoDaddyLauncher.exe" --admin
exit /b %ERRORLEVEL%
