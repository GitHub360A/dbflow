@echo off
chcp 65001 >nul
cd /d "%~dp0.."
echo 正在启动 豆包Daddy...
echo.
node bin\doubao-daddy.js start
echo.
pause
