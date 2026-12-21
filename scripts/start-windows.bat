@echo off
chcp 65001 >nul
cd /d "%~dp0.."
echo 正在启动 豆Flow（DBFlow）...
echo.
node bin\dbflow.js start
echo.
pause
