@echo off
setlocal enableextensions
chcp 65001 >nul
title 研迹ResearchTrace
cd /d "%~dp0"

set "APP=%~dp0app.py"
set "PY="

rem 优先复用本机已经配置好的运行环境
if exist "%~dp0.venv\Scripts\python.exe" (
    set "PY=%~dp0.venv\Scripts\python.exe"
) else if exist "%USERPROFILE%\.cache\acode-runtimes\acode-primary-runtime\dependencies\python\python.exe" (
    set "PY=%USERPROFILE%\.cache\acode-runtimes\acode-primary-runtime\dependencies\python\python.exe"
) else (
    where py >nul 2>nul
    if not errorlevel 1 (
        set "PY=py"
    ) else (
        where python >nul 2>nul
        if not errorlevel 1 set "PY=python"
    )
)

if not defined PY (
    echo [错误] 未找到可用的 Python 运行环境。
    echo 请先启用 AStudio 的 Python 运行环境，或安装 Python 3.12 并加入 PATH。
    pause
    exit /b 1
)

"%PY%" -c "import streamlit" >nul 2>nul
if errorlevel 1 (
    echo [错误] 当前 Python 无法加载 Streamlit。
    echo 可在项目目录运行以下命令安装依赖：
    echo     "%PY%" -m pip install -r requirements.txt
    pause
    exit /b 1
)

echo ==================================================
echo   研迹ResearchTrace
echo   正在启动本地服务，浏览器将自动打开 http://localhost:8501
echo   关闭本窗口即可停止服务。
echo ==================================================
echo.

"%PY%" -m streamlit run "%APP%" --server.address 127.0.0.1 --server.port 8501 --browser.gatherUsageStats false

endlocal
