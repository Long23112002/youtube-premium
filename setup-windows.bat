@echo off
setlocal EnableExtensions
chcp 65001 >nul
title YouTube Premium TV - Windows 1-Click Setup
cd /d "%~dp0"

echo ========================================================================
echo   YouTube Premium (Samsung Tizen TV) - Cai dat Windows 1-Click
echo ========================================================================
echo.

if not exist "%~dp0scripts\setup-windows.ps1" (
    echo [LOI] Khong tim thay "%~dp0scripts\setup-windows.ps1".
    echo Hay dam bao ban da tai day du ma nguon du an bang lenh git pull.
    echo.
    pause
    exit /b 1
)

where powershell >nul 2>nul
if errorlevel 1 (
    echo [LOI] Khong tim thay Windows PowerShell trong PATH.
    echo Vui long chay tren Windows 10/11 hoac mo PowerShell thu cong.
    echo.
    pause
    exit /b 1
)

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\setup-windows.ps1" %*
set "EXIT_CODE=%ERRORLEVEL%"

echo.
if not "%EXIT_CODE%"=="0" (
    echo [CANH BAO] Qua trinh cai dat ket thuc voi ma loi %EXIT_CODE%.
    echo Vui long kiem tra thong bao phia tren roi chay lai setup-windows.bat.
) else (
    echo Hoan tat setup-windows.bat.
)
echo.
pause
endlocal & exit /b %EXIT_CODE%
