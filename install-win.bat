@echo off
setlocal
cd /d "%~dp0"
node scripts\install-win.js %*
set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" (
    echo.
    echo Installer build failed with exit code %EXIT_CODE%.
    pause
)
exit /b %EXIT_CODE%
