@echo off
rem ============================================================
rem  DBFlow Doubao upgrade adaptation check (read-only, no UAC).
rem  Probes CDP version, panel injection and core DOM selectors,
rem  writes logs\adapt-report.json and keeps this window open.
rem ============================================================
setlocal
set "APPDIR=%~dp0"
set "NODE_EXE=%APPDIR%scripts\runtime\node\dbflow-runtime.exe"
set "CLI=%APPDIR%scripts\bin\dbflow.js"

if not exist "%CLI%" (
  echo ERROR: %CLI% was not found.
  pause
  exit /b 1
)
if not exist "%NODE_EXE%" set "NODE_EXE=node"

echo Running DBFlow adaptation check...
echo.
"%NODE_EXE%" "%CLI%" adapt %*
set "RC=%ERRORLEVEL%"
echo.
if "%RC%"=="0" (
  echo [OK] Adaptation check passed.
) else (
  echo [CHECK] Adaptation needs attention (exit %RC%^). See docs\DOUBAO-UPGRADE-PLAYBOOK.md.
)
echo This window stays open so you can read the result.
pause
exit /b %RC%
