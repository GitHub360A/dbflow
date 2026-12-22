@echo off
rem Add or restore --remote-debugging-port on the desktop Doubao shortcut.
rem User-level only, no UAC. Original arguments are backed up under %APPDATA%\DBFlow\logs.
setlocal
set "MODE=%~1"
if "%MODE%"=="" set "MODE=enable"
cscript //nologo "%~dp0Set-Doubao-Debug-Shortcut.vbs" %MODE%
exit /b %errorlevel%
