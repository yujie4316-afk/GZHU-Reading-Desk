@echo off
setlocal
cd /d "%~dp0"
where npm.cmd >nul 2>nul || (echo Install Node.js 22 or newer first. & pause & exit /b 1)
call npm.cmd ci --ignore-scripts --no-audit --no-fund
if errorlevel 1 (pause & exit /b 1)
call start.cmd
