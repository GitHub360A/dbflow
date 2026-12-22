@echo off
rem ============================================================
rem  Disable DBFlow companion guard and stop its resident loop.
rem  This does NOT stop the DBFlow daemon itself.
rem ============================================================
setlocal
set "VBS=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\DBFlow-Companion.vbs"
set "DBDIR=%APPDATA%\DBFlow\logs"
if not exist "%DBDIR%" mkdir "%DBDIR%" 2>nul
> "%DBDIR%\companion-guard.stop" echo stop
if exist "%VBS%" del /f /q "%VBS%"
if exist "%~dp0Set-Doubao-Debug-Shortcut.cmd" call "%~dp0Set-Doubao-Debug-Shortcut.cmd" disable
if exist "%~dp0DBFlowLauncher.exe" "%~dp0DBFlowLauncher.exe" --stop-companion
echo Companion guard disabled. The DBFlow daemon keeps running.
pause
