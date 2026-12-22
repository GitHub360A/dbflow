@echo off
rem ============================================================
rem  Enable DBFlow companion guard (user-level, no UAC).
rem  Writes a startup VBS, starts it immediately in this session,
rem  and keeps the window open so the result is visible.
rem ============================================================
setlocal
set "APPDIR=%~dp0"
set "STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
set "VBS=%STARTUP%\DBFlow-Companion.vbs"
set "DBDIR=%APPDATA%\DBFlow\logs"

if not exist "%APPDIR%DBFlowLauncher.exe" (
  echo ERROR: DBFlowLauncher.exe was not found beside this script.
  pause
  exit /b 1
)
if not exist "%APPDIR%DBFlow-Companion.vbs" (
  echo ERROR: DBFlow-Companion.vbs was not found beside this script.
  pause
  exit /b 1
)
if not exist "%DBDIR%" mkdir "%DBDIR%" 2>nul

> "%VBS%" echo Option Explicit
>> "%VBS%" echo Const APPDIR = "%APPDIR%"
type "%APPDIR%DBFlow-Companion.vbs" >> "%VBS%"
if exist "%DBDIR%\companion-guard.stop" del /f /q "%DBDIR%\companion-guard.stop"

echo Autostart written: %VBS%
echo Starting companion guard now...
start "" wscript.exe "%VBS%"

if exist "%APPDIR%Set-Doubao-Debug-Shortcut.cmd" call "%APPDIR%Set-Doubao-Debug-Shortcut.cmd" enable

timeout /t 6 /nobreak >nul
echo.
if exist "%DBDIR%\companion.json" (
  echo [OK] Companion is running. Doubao startup will now bring up DBFlow.
) else (
  echo [WARN] Companion heartbeat not seen yet. Wait 20 seconds, or run:
  echo        "%APPDIR%DBFlowLauncher.exe" --companion
)
echo.
echo This window stays open so you can read the result.
pause
