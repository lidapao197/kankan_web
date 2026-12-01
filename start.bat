@echo off
setlocal
cd /d "%~dp0"
title kankan 影视导航 本地服务

where node >nul 2>nul
if errorlevel 1 (
    echo.
    echo   [错误] 未检测到 Node.js，请先安装并勾选加入 PATH
    echo          下载地址: https://nodejs.org/zh-cn
    echo.
    pause
    exit /b 1
)

if not exist "server.js" (
    echo.
    echo   [错误] 找不到 server.js，请确认脚本与代码在同一目录
    echo.
    pause
    exit /b 1
)

if not exist "node_modules\express" (
    echo.
    echo   首次运行，正在安装依赖，请稍候...
    call npm install --no-audit --no-fund
    if errorlevel 1 (
        echo   [失败] 依赖安装失败，请检查网络后重试
        pause
        exit /b 1
    )
)

echo.
echo   正在启动服务...
echo.
node --env-file-if-exists=.env server.js

echo.
echo   [提示] 服务已退出，若为异常退出请查看上方信息
echo.
pause