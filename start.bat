@echo off
chcp 65001 >nul
title Server Console
cd /d "%~dp0"

rem Native desktop window first: no cmd window, no browser tab.
if exist "%~dp0bin\launcher\ServerConsole.exe" (
  start "" "%~dp0bin\launcher\ServerConsole.exe"
  exit /b 0
)

rem Fallback: run the panel directly and open it in the default browser.
set "NODE_EXE="
if exist "%~dp0runtime\node.exe" set "NODE_EXE=%~dp0runtime\node.exe"
if not defined NODE_EXE for /f "delims=" %%i in ('where node 2^>nul') do if not defined NODE_EXE set "NODE_EXE=%%i"

if not defined NODE_EXE (
  echo.
  echo  [x] Node runtime not found.
  echo      expected: %~dp0runtime\node.exe
  echo.
  pause
  exit /b 1
)

netstat -ano | findstr /C:":8791 " | findstr /C:"LISTENING" >nul 2>nul
if not errorlevel 1 (
  start "" http://127.0.0.1:8791
  timeout /t 2 >nul
  exit /b 0
)

start "" cmd /c "timeout /t 2 >nul & start http://127.0.0.1:8791"
"%NODE_EXE%" server.js --port 8791 %*

echo.
echo Panel exited. Press any key to close.
pause