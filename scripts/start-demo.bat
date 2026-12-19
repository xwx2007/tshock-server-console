@echo off
chcp 65001 >nul
title Server Console - Demo Mode
rem 脚本在 scripts\ 里，退到上一层才是工程根
cd /d "%~dp0.."

rem Prefer the bundled runtime so Node.js does not need to be installed.
set "ROOT=%~dp0.."
set "NODE_EXE="
if exist "%ROOT%\runtime\node.exe" set "NODE_EXE=%ROOT%\runtime\node.exe"
if not defined NODE_EXE for /f "delims=" %%i in ('where node 2^>nul') do if not defined NODE_EXE set "NODE_EXE=%%i"

if not defined NODE_EXE (
  echo.
  echo  [x] Node runtime not found.
  echo      - expected: %ROOT%\runtime\node.exe
  echo      - or install Node.js 18+ from https://nodejs.org/
  echo.
  pause
  exit /b 1
)

start "" cmd /c "timeout /t 2 >nul & start http://127.0.0.1:8793"
"%NODE_EXE%" server.js --demo --port 8793 %*

echo.
echo Demo panel exited. Press any key to close.
pause
