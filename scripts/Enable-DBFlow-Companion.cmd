@echo off
rem ============================================================
rem  Enable DBFlow companion autostart (user-level, no UAC).
rem  After sign-in, DBFlowLauncher.exe --companion watches for the
rem  Doubao main process and starts the DBFlow daemon when needed.
rem ============================================================
setlocal
set "APPDIR=%~dp0"
set "STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
set "VBS=%STARTUP%\DBFlow-Companion.vbs"
if not exist "%APPDIR%DBFlowLauncher.exe" (
  echo ERROR: DBFlowLauncher.exe was not found beside this script.
  pause
  exit /b 1
)
> "%VBS%" echo ' DBFlow companion autostart (user level, no admin rights)
>> "%VBS%" echo Dim sh
>> "%VBS%" echo Set sh = CreateObject("WScript.Shell")
>> "%VBS%" echo sh.Run """%APPDIR%DBFlowLauncher.exe"" --companion", 0, False
echo Enabled companion autostart:
echo   %VBS%
echo It takes effect at the next sign-in. To start it immediately, run:
echo   "%APPDIR%DBFlowLauncher.exe" --companion
