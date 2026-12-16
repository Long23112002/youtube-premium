@echo off
setlocal EnableExtensions
chcp 65001 >nul
title YouTube Premium TV - Control Center
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
    if exist "%ProgramFiles%\nodejs\node.exe" (
        set "PATH=%ProgramFiles%\nodejs;%PATH%"
    ) else if exist "%LocalAppData%\Programs\nodejs\node.exe" (
        set "PATH=%LocalAppData%\Programs\nodejs;%PATH%"
    )
)

where node >nul 2>nul
if errorlevel 1 (
    echo ========================================================================
    echo [LOI] Chua tim thay Node.js tren may tinh cua ban.
    echo.
    echo Vui long chay file setup-windows.bat truoc de tu dong cai dat
    echo Node.js, Tizen Studio, Samsung Certificate Extension va thu vien du an.
    echo ========================================================================
    echo.
    pause
    exit /b 1
)

if not exist "%~dp0dashboard\server.js" (
    echo [LOI] Khong tim thay "%~dp0dashboard\server.js".
    echo Hay kiem tra lai thu muc du an va chay git pull.
    echo.
    pause
    exit /b 1
)

echo ========================================================================
echo   YouTube Premium TV - Local Control Center
echo   Giao dien web : http://127.0.0.1:8188
echo   Nhan Ctrl+C de dung may chu.
echo ========================================================================
echo.

node "%~dp0dashboard\server.js" %*
set "EXIT_CODE=%ERRORLEVEL%"

echo.
if not "%EXIT_CODE%"=="0" (
    echo [LOI] Control Center da dung voi ma loi %EXIT_CODE%.
    echo Kiem tra xem cong 8188 co dang bi chiem dung boi cua so khac khong.
) else (
    echo Control Center da dung an toan.
)
echo.
pause
endlocal & exit /b %EXIT_CODE%
