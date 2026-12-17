@echo off
setlocal
set "APP_DIR=%~dp0"
where node.exe >nul 2>nul || (echo Please install Node.js 22 or newer & pause & exit /b 1)
set "NODE_EXE=node.exe"
if not exist "%APP_DIR%node_modules\playwright-core\package.json" (
  echo Run npm ci in this folder first.
  pause
  exit /b 1
)
"%NODE_EXE%" "%APP_DIR%src\server.js"
if errorlevel 1 pause
endlocal
