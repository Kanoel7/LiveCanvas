@echo off
setlocal EnableDelayedExpansion
title LiveCanvas
cd /d "%~dp0"

:: Load optional .env overrides
if exist ".env" (
    for /f "usebackq tokens=1,* delims==" %%A in (".env") do (
        set "k=%%A"
        if not "!k!"=="" if not "!k:~0,1!"=="#" set "%%A=%%B"
    )
)

if not defined INVOKEAI_URL set "INVOKEAI_URL=http://127.0.0.1:9090"
if not defined LIVECANVAS_PORT set "LIVECANVAS_PORT=7860"

:: Auto-discover InvokeAI installation if INVOKEAI_ROOT is not set
if not defined INVOKEAI_ROOT (
    for %%D in (
        "%USERPROFILE%\invokeai"
        "%USERPROFILE%\InvokeAI"
        "%LOCALAPPDATA%\InvokeAI"
        "C:\InvokeAI" "D:\InvokeAI" "E:\InvokeAI"
        "C:\Apps\InvokeAI" "D:\Apps\InvokeAI" "E:\Apps\InvokeAI"
    ) do (
        if not defined INVOKEAI_ROOT if exist "%%~D\.venv\Scripts\invokeai-web.exe" (
            set "INVOKEAI_ROOT=%%~D"
        )
    )
)

set "INVOKE_WEB="
if defined INVOKEAI_ROOT if exist "%INVOKEAI_ROOT%\.venv\Scripts\invokeai-web.exe" (
    set "INVOKE_WEB=%INVOKEAI_ROOT%\.venv\Scripts\invokeai-web.exe"
)
if not defined INVOKE_WEB (
    for /f "delims=" %%P in ('where invokeai-web 2^>nul') do if not defined INVOKE_WEB set "INVOKE_WEB=%%P"
)

:: Select Python executable (local .venv -> InvokeAI .venv -> system python)
set "PYTHON_EXE="
if exist ".venv\Scripts\python.exe" set "PYTHON_EXE=%~dp0.venv\Scripts\python.exe"
if not defined PYTHON_EXE if defined INVOKEAI_ROOT if exist "%INVOKEAI_ROOT%\.venv\Scripts\python.exe" (
    set "PYTHON_EXE=%INVOKEAI_ROOT%\.venv\Scripts\python.exe"
)
if not defined PYTHON_EXE set "PYTHON_EXE=python"

:: 1. Ensure InvokeAI engine is running
powershell -NoProfile -Command "try { Invoke-RestMethod '%INVOKEAI_URL%/api/v1/app/version' -TimeoutSec 2 | Out-Null; exit 0 } catch { exit 1 }"
if errorlevel 1 (
    if defined INVOKE_WEB (
        echo Starting InvokeAI engine in background...
        if defined INVOKEAI_ROOT (
            start "InvokeAI Engine" /min "%INVOKE_WEB%" --root "%INVOKEAI_ROOT%"
        ) else (
            start "InvokeAI Engine" /min "%INVOKE_WEB%"
        )
        echo Waiting for InvokeAI engine to be ready...
        powershell -NoProfile -Command "for($i=0;$i -lt 60;$i++){ Start-Sleep 1; try { Invoke-RestMethod '%INVOKEAI_URL%/api/v1/app/version' -TimeoutSec 2 | Out-Null; exit 0 } catch {} }; exit 1"
    ) else (
        echo [!] InvokeAI is not running at %INVOKEAI_URL% and was not found automatically.
        echo     Start InvokeAI manually or set INVOKEAI_ROOT in .env.
    )
)

:: 2. If LiveCanvas is already running, just open the browser
powershell -NoProfile -Command "try { Invoke-RestMethod 'http://127.0.0.1:%LIVECANVAS_PORT%/api/status' -TimeoutSec 2 | Out-Null; exit 0 } catch { exit 1 }"
if not errorlevel 1 (
    start "" "http://127.0.0.1:%LIVECANVAS_PORT%"
    exit /b 0
)

:: 3. Start LiveCanvas and open browser once ready
echo Starting LiveCanvas on http://127.0.0.1:%LIVECANVAS_PORT% ...
start "" /b powershell -NoProfile -WindowStyle Hidden -Command "for($i=0;$i -lt 30;$i++){ Start-Sleep -Milliseconds 400; try { Invoke-RestMethod 'http://127.0.0.1:%LIVECANVAS_PORT%/api/status' -TimeoutSec 1 | Out-Null; Start-Process 'http://127.0.0.1:%LIVECANVAS_PORT%'; break } catch {} }"
"%PYTHON_EXE%" server.py
pause
