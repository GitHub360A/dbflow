@echo off
rem ============================================================
rem  DoubaoDaddy portable entry -- ADMIN MODE (double-click after unzip).
rem  One UAC prompt: after elevation Doubao runs as administrator,
rem  so PowerShell calls it makes inherit the admin token and no
rem  longer trigger a Windows UAC dialog.
rem ============================================================
setlocal
cd /d "%~dp0"
if not exist "%~dp0DoubaoDaddyLauncher.exe" (
  echo ERROR: %~dp0DoubaoDaddyLauncher.exe was not found.
  pause
  exit /b 1
)
rem start 后立即退出：不留下黑色 cmd 窗口；UAC 点是后由 Elevated 启动器在后台拉起豆包
start "" "%~dp0DoubaoDaddyLauncher.exe" --admin
exit /b 0
