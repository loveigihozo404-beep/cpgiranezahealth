@echo off
setlocal
powershell.exe -NoProfile -File "%~dp0start-api-local-4001.ps1"
exit /b %ERRORLEVEL%
