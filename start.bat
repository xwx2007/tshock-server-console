@echo off
chcp 65001 >nul
title Server Console
rem 源码版启动脚本：仓库根目录双击即可。现成包（Setup/Portable）里是同一份，
rem 区别只是包里自带 runtime\node.exe，源码版需要你自己装 Node.js 18+。
cd /d "%~dp0"

set "ROOT=%~dp0"
set "NODE_EXE="
if exist "%ROOT%runtime\node.exe" set "NODE_EXE=%ROOT%runtime\node.exe"
if not defined NODE_EXE for /f "delims=" %%i in ('where node 2^>nul') do if not defined NODE_EXE set "NODE_EXE=%%i"

if not defined NODE_EXE (
  echo.
  echo  [x] 没找到 Node.js。
  echo      源码版需要自己装 Node.js 18 以上：https://nodejs.org/
  echo      或者下载 Releases 里的现成包，包里自带运行时，不用装。
  echo.
  pause
  exit /b 1
)

rem 检查 Node 版本 >= 18
for /f "delims=" %%v in ('"%NODE_EXE%" -p "process.versions.node.split('.')[0]"') do set "NODE_MAJOR=%%v"
if %NODE_MAJOR% LSS 18 (
  echo  [x] Node 版本太老（%NODE_MAJOR%），面板要 18 以上，请升级：https://nodejs.org/
  pause
  exit /b 1
)

rem 首次运行：没有 config.json 就从示例生成（密码在里面，第一次登录会要求改）
if not exist "%ROOT%config.json" (
  echo 第一次运行，正在生成 config.json …
  copy /y "%ROOT%config.example.json" "%ROOT%config.json" >nul
)

echo 面板启动中，浏览器打开 http://127.0.0.1:8791
echo 关掉这个窗口 = 关掉面板（游戏服若在跑会被一起停，停前先在面板里存档停服）。
"%NODE_EXE%" server.js %*

echo.
echo 面板已退出。按任意键关闭窗口。
pause
