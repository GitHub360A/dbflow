@echo off
rem ============================================================
rem  Disable DBFlow companion autostart and stop its resident loop.
rem  This does NOT stop the DBFlow daemon itself.
rem ============================================================
setlocal
set "VBS=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\DBFlow-Companion.vbs"
if exist "%VBS%" del /f /q "%VBS%"
if exist "%~dp0DBFlowLauncher.exe" "%~dp0DBFlowLauncher.exe" --stop-companion
echo Companion autostart disabled. The DBFlow daemon keeps running.
