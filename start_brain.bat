@echo off
title Marrow Brain
cd /d "%~dp0brain"
echo Starting Marrow brain on ws://localhost:7700...

:loop
npm start
echo.
echo [watchdog] Brain exited — restarting in 3 seconds...
timeout /t 3 /nobreak >nul
goto loop
